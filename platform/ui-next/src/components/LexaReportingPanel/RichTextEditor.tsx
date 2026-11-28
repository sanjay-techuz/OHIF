/**
 * @author Sanjay Balai
 * @description Thin React-Quill wrapper used by the Lexa Correct flow's
 * "Report to be reviewed" field. Mirrors the admin panel's pattern (admin
 * uses react-quill 2.0 in 15+ places for description-style fields) but kept
 * minimal — no image upload, no link processing, no react-hook-form binding.
 *
 * The Lexa panel holds plain text in `reportText` (what gets submitted to
 * Gemini) and HTML in `reportHtml` (what the editor displays). Conversions
 * happen at the boundaries; this component just renders the editor.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactQuill from 'react-quill';
import 'react-quill/dist/quill.snow.css';

interface Props {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  /** Min editor body height in px. Defaults to 280. */
  minHeight?: number;
  /**
   * Max editor body height in px. When set, only the text area scrolls (overflow-y: auto) while the
   * toolbar stays fixed above it — so the formatting buttons stay visible in a long document.
   */
  maxHeight?: number;
  /** Quill toolbar config. Defaults to TOOLBAR (callers like the Report pass a richer one). */
  toolbar?: any[];
  /**
   * When provided, image support is enabled: an image toolbar button, paste/drop upload, and a
   * hover "remove" (×) button on each image. The callback uploads one file and returns the stored
   * blob path + a URL to embed. Without it, the editor has no image support (unchanged for the 15+
   * other usages).
   */
  onImageUpload?: (file: File) => Promise<{ url: string; path: string }>;
  /** Called with the blob path when the user removes an image via its hover × (collect for save). */
  onImageRemoved?: (path: string) => void;
  /**
   * Called with the blob path the instant the user removes an image via its hover ×, so the caller can
   * delete the blob from storage immediately — whether or not the report/note is ever saved.
   */
  onImageDelete?: (path: string) => void | Promise<void>;
}

// Pull our blob path out of an <img src> (bare path or a presigned URL that contains it).
const RICH_IMAGE_PREFIX = 'reports-images';
const extractOwnImagePath = (src: string | null | undefined): string | null => {
  if (!src) return null;
  const m = src.match(new RegExp(`${RICH_IMAGE_PREFIX}/[^?#"'\\s]+`));
  return m ? m[0] : null;
};

const TOOLBAR = [
  [{ header: [1, 2, 3, false] }],
  ['bold', 'italic', 'underline', 'strike'],
  [{ list: 'ordered' }, { list: 'bullet' }],
  ['blockquote'],
  ['clean'],
];

// ---------------------------------------------------------------------------
// Color math for the in-popover custom picker (HSV ⇄ hex). The picker is built
// as plain HTML inside the dropdown so it never closes mid-selection the way the
// browser's native <input type="color"> dialog does.
// ---------------------------------------------------------------------------
const toHex = (n: number) => Math.round(n).toString(16).padStart(2, '0');

const hsvToHex = (h: number, s: number, v: number): string => {
  const c = v * s;
  const hh = (h % 360) / 60;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh >= 0 && hh < 1) {
    [r, g, b] = [c, x, 0];
  } else if (hh < 2) {
    [r, g, b] = [x, c, 0];
  } else if (hh < 3) {
    [r, g, b] = [0, c, x];
  } else if (hh < 4) {
    [r, g, b] = [0, x, c];
  } else if (hh < 5) {
    [r, g, b] = [x, 0, c];
  } else {
    [r, g, b] = [c, 0, x];
  }
  const m = v - c;
  return `#${toHex((r + m) * 255)}${toHex((g + m) * 255)}${toHex((b + m) * 255)}`;
};

const hexToHsv = (hex: string): { h: number; s: number; v: number } | null => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) {
    return null;
  }
  const int = parseInt(m[1], 16);
  const r = ((int >> 16) & 255) / 255;
  const g = ((int >> 8) & 255) / 255;
  const b = (int & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) {
      h = 60 * (((g - b) / d) % 6);
    } else if (max === g) {
      h = 60 * ((b - r) / d + 2);
    } else {
      h = 60 * ((r - g) / d + 4);
    }
  }
  if (h < 0) {
    h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
};

const RichTextEditor: React.FC<Props> = ({
  value,
  onChange,
  placeholder,
  minHeight = 280,
  maxHeight,
  toolbar,
  onImageUpload,
  onImageRemoved,
  onImageDelete,
}) => {
  const quillRef = useRef<ReactQuill>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  // Keep the latest upload/remove callbacks in refs so the Quill handlers/listeners (registered once)
  // always call the current ones without re-registering.
  const uploadRef = useRef(onImageUpload);
  uploadRef.current = onImageUpload;
  const removedRef = useRef(onImageRemoved);
  removedRef.current = onImageRemoved;
  const deleteRef = useRef(onImageDelete);
  deleteRef.current = onImageDelete;
  // Last real text selection in the editor. Opening a color input blurs the editor, so we remember
  // the selection as it changes and restore it before applying a custom color.
  const lastRangeRef = useRef<{ index: number; length: number } | null>(null);
  // Bumped to retry the one-time dropdown injection if the editor isn't mounted on the first pass.
  const [injectTick, setInjectTick] = useState(0);

  // Apply a chosen custom color to the remembered selection.
  const applyCustomColor = (format: 'color' | 'background', color: string) => {
    const editor = quillRef.current?.getEditor();
    if (!editor) {
      return;
    }
    const range = lastRangeRef.current;
    if (range) {
      editor.setSelection(range.index, range.length);
    }
    editor.format(format, color);
  };

  // Add a "+ Custom colour" row + an in-popover color picker to the bottom of the text-color and
  // highlight dropdowns. The picker is built as plain HTML (saturation/value box + hue slider + hex +
  // Apply) INSIDE the dropdown, so it stays open while the user drags to choose a shade — unlike the
  // browser's native color dialog, which closes on any focus change (including screenshots). All
  // interactions stopPropagation so Quill never treats them as an outside-click that closes the
  // dropdown. The editor selection is tracked so the picked color lands on the right text.
  useEffect(() => {
    const root = wrapperRef.current;
    const editor = quillRef.current?.getEditor();
    if (!root || !editor) {
      // The editor/toolbar mount with react-quill; retry on the next frame if not ready yet.
      const raf = requestAnimationFrame(() => setInjectTick(t => t + 1));
      return () => cancelAnimationFrame(raf);
    }

    const onSelectionChange = (range: { index: number; length: number } | null) => {
      if (range) {
        lastRangeRef.current = range;
      }
    };
    editor.on('selection-change', onSelectionChange);

    const buildPicker = (format: 'color' | 'background'): HTMLElement => {
      // Start from the brand color for that format.
      const start = hexToHsv(format === 'background' ? '#FFC000' : '#FF2768') ?? { h: 340, s: 0.8, v: 1 };
      let h = start.h;
      let s = start.s;
      let v = start.v;

      const wrap = document.createElement('div');
      wrap.className = 'rte-custom-wrap';

      const header = document.createElement('div');
      header.className = 'rte-custom-color';
      const swatch = document.createElement('span');
      swatch.className = 'rte-custom-swatch';
      header.appendChild(swatch);
      header.appendChild(document.createTextNode('+ Custom colour'));

      const panel = document.createElement('div');
      panel.className = 'rte-custom-panel';
      panel.style.display = 'none';

      const sv = document.createElement('div');
      sv.className = 'rte-sv';
      const svMarker = document.createElement('div');
      svMarker.className = 'rte-sv-marker';
      sv.appendChild(svMarker);

      const hue = document.createElement('div');
      hue.className = 'rte-hue';
      const hueMarker = document.createElement('div');
      hueMarker.className = 'rte-hue-marker';
      hue.appendChild(hueMarker);

      const foot = document.createElement('div');
      foot.className = 'rte-foot';
      const preview = document.createElement('span');
      preview.className = 'rte-preview';
      const hex = document.createElement('input');
      hex.className = 'rte-hex';
      hex.type = 'text';
      hex.spellcheck = false;
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'rte-apply';
      apply.textContent = 'Apply';
      foot.appendChild(preview);
      foot.appendChild(hex);
      foot.appendChild(apply);

      panel.appendChild(sv);
      panel.appendChild(hue);
      panel.appendChild(foot);
      wrap.appendChild(header);
      wrap.appendChild(panel);

      const render = () => {
        const hueHex = hsvToHex(h, 1, 1);
        sv.style.background = `linear-gradient(to top, #000, rgba(0,0,0,0)), linear-gradient(to right, #fff, rgba(255,255,255,0)), ${hueHex}`;
        svMarker.style.left = `${s * 100}%`;
        svMarker.style.top = `${(1 - v) * 100}%`;
        hueMarker.style.left = `${(h / 360) * 100}%`;
        const hx = hsvToHex(h, s, v);
        preview.style.background = hx;
        swatch.style.background = hx;
        if (document.activeElement !== hex) {
          hex.value = hx.toUpperCase();
        }
      };

      // Dragging: listen on document for move/up so the drag continues even if the pointer leaves
      // the small box. Only mousedown starts inside the popover (and is stopPropagation'd), so Quill
      // never sees an outside-click and the dropdown stays open throughout.
      const startDrag = (moveFn: (e: MouseEvent) => void) => (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        moveFn(e);
        const onMove = (ev: MouseEvent) => moveFn(ev);
        const onUp = () => {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      };
      const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
      sv.addEventListener(
        'mousedown',
        startDrag(e => {
          const rect = sv.getBoundingClientRect();
          s = clamp01((e.clientX - rect.left) / rect.width);
          v = 1 - clamp01((e.clientY - rect.top) / rect.height);
          render();
        })
      );
      hue.addEventListener(
        'mousedown',
        startDrag(e => {
          const rect = hue.getBoundingClientRect();
          h = clamp01((e.clientX - rect.left) / rect.width) * 360;
          render();
        })
      );

      // Keep every click inside the picker from bubbling out and collapsing the dropdown.
      panel.addEventListener('mousedown', e => e.stopPropagation());

      header.addEventListener('mousedown', e => {
        e.preventDefault();
        e.stopPropagation();
      });
      header.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const show = panel.style.display === 'none';
        panel.style.display = show ? 'block' : 'none';
        if (show) {
          render();
        }
      });

      const readHex = () => {
        const c = hexToHsv(hex.value);
        if (c) {
          h = c.h;
          s = c.s;
          v = c.v;
          render();
        }
      };
      hex.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          readHex();
        }
      });
      hex.addEventListener('change', readHex);

      apply.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        applyCustomColor(format, hsvToHex(h, s, v));
        wrap.closest('.ql-picker')?.classList.remove('ql-expanded');
        panel.style.display = 'none';
      });

      render();
      return wrap;
    };

    const addCustomRow = (pickerClass: string, format: 'color' | 'background') => {
      const options = root.querySelector(`.ql-toolbar .ql-color-picker.${pickerClass} .ql-picker-options`);
      if (!options || options.querySelector('.rte-custom-wrap')) {
        return;
      }
      options.appendChild(buildPicker(format));
    };

    addCustomRow('ql-color', 'color');
    addCustomRow('ql-background', 'background');

    return () => {
      editor.off('selection-change', onSelectionChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [injectTick]);

  // Upload one image file and insert it at the cursor as an <img src="<presigned url>">.
  const uploadAndInsert = async (file: File) => {
    const upload = uploadRef.current;
    const editor = quillRef.current?.getEditor();
    if (!upload || !editor || !file) {
      return;
    }
    try {
      const { url } = await upload(file);
      const range = editor.getSelection(true);
      const index = range ? range.index : editor.getLength();
      editor.insertEmbed(index, 'image', url, 'user');
      editor.setSelection(index + 1, 0);
    } catch (e) {
      // The caller (ViewerLayout) surfaces upload errors; keep the editor usable.
      // eslint-disable-next-line no-console
      console.error('Rich-text image upload failed:', e);
    }
  };
  const uploadAndInsertRef = useRef(uploadAndInsert);
  uploadAndInsertRef.current = uploadAndInsert;

  const modules = useMemo(() => {
    const container = toolbar ?? TOOLBAR;
    if (!onImageUpload) {
      return { toolbar: container };
    }
    const hasImage = container.some(g => Array.isArray(g) && g.includes('image'));
    const withImage = hasImage ? container : [...container, ['image']];
    return {
      toolbar: {
        container: withImage,
        handlers: {
          // Replace Quill's default (base64) image handler with an upload-then-embed flow.
          image() {
            const input = document.createElement('input');
            input.setAttribute('type', 'file');
            input.setAttribute('accept', 'image/png,image/jpeg,image/jpg,image/webp,image/gif');
            input.onchange = () => {
              const file = input.files && input.files[0];
              if (file) {
                void uploadAndInsertRef.current(file);
              }
            };
            input.click();
          },
        },
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolbar, !!onImageUpload]);

  // Paste / drop image FILES → upload (never inline base64); and drag an existing image WITHIN the
  // editor to reposition it. Images flow inline, so several can sit on one row and be reordered.
  useEffect(() => {
    if (!onImageUpload) {
      return;
    }
    const editor = quillRef.current?.getEditor();
    const root = editor?.root as HTMLElement | undefined;
    if (!editor || !root) {
      return;
    }
    // The image being dragged within the editor (reposition), or null while a file is being dragged in.
    let dragNode: HTMLImageElement | null = null;

    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) {
        return;
      }
      for (const it of Array.from(items)) {
        if (it.type && it.type.startsWith('image/')) {
          const file = it.getAsFile();
          if (file) {
            e.preventDefault();
            void uploadAndInsertRef.current(file);
            return;
          }
        }
      }
    };

    const onDragStart = (e: DragEvent) => {
      const t = e.target as HTMLElement;
      if (t && t.tagName === 'IMG' && root.contains(t)) {
        dragNode = t as HTMLImageElement;
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          // Firefox only starts a drag when some data is set.
          try {
            e.dataTransfer.setData('text/plain', '');
          } catch {
            /* no-op */
          }
        }
      } else {
        dragNode = null;
      }
    };
    const onDragEnd = () => {
      dragNode = null;
    };
    const onDragOver = (e: DragEvent) => {
      const hasFiles = Array.from(e.dataTransfer?.types || []).includes('Files');
      if (dragNode || hasFiles) {
        e.preventDefault(); // allow the drop (internal move or external file)
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = dragNode ? 'move' : 'copy';
        }
      }
    };

    // The Quill index at a screen point (falls back to the document end).
    const indexFromPoint = (x: number, y: number): number => {
      const doc = document as unknown as {
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
        caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
      };
      let range: Range | null = null;
      if (doc.caretRangeFromPoint) {
        range = doc.caretRangeFromPoint(x, y);
      } else if (doc.caretPositionFromPoint) {
        const pos = doc.caretPositionFromPoint(x, y);
        if (pos) {
          range = document.createRange();
          range.setStart(pos.offsetNode, pos.offset);
          range.collapse(true);
        }
      }
      if (range && root.contains(range.startContainer)) {
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
        const r = editor.getSelection();
        if (r) {
          return r.index;
        }
      }
      return editor.getLength();
    };

    const onDrop = (e: DragEvent) => {
      const files = e.dataTransfer?.files;
      if (files && files.length) {
        const imgs = Array.from(files).filter(f => f.type.startsWith('image/'));
        if (imgs.length) {
          e.preventDefault();
          imgs.forEach(f => void uploadAndInsertRef.current(f));
        }
        dragNode = null;
        return;
      }
      // No files → reposition the image being dragged, if any.
      const node = dragNode;
      dragNode = null;
      if (!node) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      try {
        const Q = (ReactQuill as unknown as { Quill: any }).Quill;
        const srcBlot = Q?.find(node);
        if (!srcBlot) {
          return;
        }
        const srcIndex = editor.getIndex(srcBlot);
        const src = node.getAttribute('src');
        const width = node.getAttribute('width');
        if (!src) {
          return;
        }
        const target = indexFromPoint(e.clientX, e.clientY);
        editor.deleteText(srcIndex, 1, 'user');
        let insertAt = target > srcIndex ? target - 1 : target;
        insertAt = Math.max(0, Math.min(insertAt, editor.getLength()));
        editor.insertEmbed(insertAt, 'image', src, 'user');
        if (width) {
          editor.formatText(insertAt, 1, 'width', width, 'user');
        }
        editor.setSelection(insertAt + 1, 0);
      } catch {
        /* no-op */
      }
    };

    root.addEventListener('paste', onPaste, true);
    root.addEventListener('dragstart', onDragStart, true);
    root.addEventListener('dragend', onDragEnd, true);
    root.addEventListener('dragover', onDragOver, true);
    root.addEventListener('drop', onDrop, true);
    return () => {
      root.removeEventListener('paste', onPaste, true);
      root.removeEventListener('dragstart', onDragStart, true);
      root.removeEventListener('dragend', onDragEnd, true);
      root.removeEventListener('dragover', onDragOver, true);
      root.removeEventListener('drop', onDrop, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [injectTick, !!onImageUpload]);

  // Per-image controls shown on hover: a "remove" (×) button at the top-right and a drag handle at the
  // bottom-right to resize the image's width (aspect ratio kept). Clicking × removes the image from the
  // editor, reports its path for Save, AND deletes the blob immediately (onImageDelete). Resizing sets
  // the <img width> attribute via Quill so it persists in the saved HTML. Text edits never trigger this.
  useEffect(() => {
    if (!onImageUpload) {
      return;
    }
    const root = wrapperRef.current;
    const editor = quillRef.current?.getEditor();
    if (!root || !editor) {
      return;
    }
    const editorRoot = editor.root as HTMLElement;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rte-img-remove';
    btn.setAttribute('title', 'Remove image');
    btn.textContent = '×';
    btn.style.display = 'none';
    root.appendChild(btn);

    const grip = document.createElement('div');
    grip.className = 'rte-img-resize';
    grip.setAttribute('title', 'Drag to resize');
    grip.style.display = 'none';
    root.appendChild(grip);

    let currentImg: HTMLImageElement | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    let resizing = false;

    const place = (img: HTMLImageElement) => {
      const ir = img.getBoundingClientRect();
      const rr = root.getBoundingClientRect();
      btn.style.display = 'flex';
      btn.style.top = `${ir.top - rr.top + 6}px`;
      btn.style.left = `${ir.left - rr.left + ir.width - 28}px`;
      grip.style.display = 'block';
      grip.style.top = `${ir.top - rr.top + ir.height - 16}px`;
      grip.style.left = `${ir.left - rr.left + ir.width - 16}px`;
    };
    const hideControls = () => {
      btn.style.display = 'none';
      grip.style.display = 'none';
      currentImg = null;
    };
    const clearHide = () => {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
    };
    const scheduleHide = () => {
      if (resizing) {
        return;
      }
      hideTimer = setTimeout(hideControls, 300);
    };
    const onOver = (e: Event) => {
      const t = e.target as HTMLElement;
      if (t && t.tagName === 'IMG' && editorRoot.contains(t)) {
        currentImg = t as HTMLImageElement;
        clearHide();
        place(currentImg);
      }
    };
    const onClick = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!currentImg) {
        return;
      }
      const path = extractOwnImagePath(currentImg.getAttribute('src'));
      try {
        const Q = (ReactQuill as unknown as { Quill: any }).Quill;
        const blot = Q?.find(currentImg);
        if (blot) {
          editor.deleteText(editor.getIndex(blot), 1, 'user');
        }
      } catch {
        /* no-op */
      }
      if (path) {
        // Report for the Save-time reconcile AND delete the blob now (with or without save).
        removedRef.current?.(path);
        void Promise.resolve(deleteRef.current?.(path)).catch(() => {
          /* best-effort; the Save-time reconcile is the backstop */
        });
      }
      hideControls();
    };

    // Resize by dragging the bottom-right handle. Live feedback mutates the width attribute directly;
    // on release we commit it through Quill (formatText on the image blot) so it lands in the delta/HTML.
    const onGripDown = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!currentImg) {
        return;
      }
      const img = currentImg;
      resizing = true;
      clearHide();
      const startX = e.clientX;
      const startWidth = img.getBoundingClientRect().width;
      const maxWidth = Math.max(60, editorRoot.clientWidth - 24);
      const onMove = (ev: MouseEvent) => {
        const next = Math.round(Math.min(maxWidth, Math.max(40, startWidth + (ev.clientX - startX))));
        img.setAttribute('width', String(next));
        img.style.width = `${next}px`;
        place(img);
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        resizing = false;
        const finalWidth = Math.round(img.getBoundingClientRect().width);
        img.style.width = '';
        try {
          const Q = (ReactQuill as unknown as { Quill: any }).Quill;
          const blot = Q?.find(img);
          if (blot) {
            editor.formatText(editor.getIndex(blot), 1, 'width', String(finalWidth), 'user');
          }
        } catch {
          /* no-op — the width attribute is already set on the DOM node */
        }
        place(img);
        scheduleHide();
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    };

    const container = root.querySelector('.ql-container');
    const onScroll = () => {
      if (currentImg) {
        place(currentImg);
      }
    };

    editorRoot.addEventListener('mouseover', onOver);
    editorRoot.addEventListener('mouseleave', scheduleHide);
    btn.addEventListener('mouseenter', clearHide);
    btn.addEventListener('mouseleave', scheduleHide);
    btn.addEventListener('click', onClick);
    grip.addEventListener('mouseenter', clearHide);
    grip.addEventListener('mouseleave', scheduleHide);
    grip.addEventListener('mousedown', onGripDown);
    container?.addEventListener('scroll', onScroll);

    return () => {
      editorRoot.removeEventListener('mouseover', onOver);
      editorRoot.removeEventListener('mouseleave', scheduleHide);
      container?.removeEventListener('scroll', onScroll);
      clearHide();
      btn.remove();
      grip.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [injectTick, !!onImageUpload]);

  return (
    <div
      ref={wrapperRef}
      className="lexa-rte overflow-hidden rounded-lg border border-[#4F4F4F]"
      style={{ backgroundColor: 'rgba(11, 10, 10, 0.4)' }}
    >
      <style>{`
                .lexa-rte .ql-toolbar {
                    border: none;
                    border-bottom: 1px solid #4F4F4F;
                    background: rgba(35, 35, 35, 0.6);
                    padding: 6px 10px;
                }
                .lexa-rte .ql-toolbar .ql-stroke { stroke: #FFFFFF; opacity: 0.85; }
                .lexa-rte .ql-toolbar .ql-fill { fill: #FFFFFF; opacity: 0.85; }
                .lexa-rte .ql-toolbar .ql-picker { color: #FFFFFF; opacity: 0.85; }
                .lexa-rte .ql-toolbar button:hover .ql-stroke,
                .lexa-rte .ql-toolbar button.ql-active .ql-stroke,
                .lexa-rte .ql-toolbar .ql-picker-label:hover,
                .lexa-rte .ql-toolbar .ql-picker-label.ql-active { stroke: #FF2768; color: #FF2768; opacity: 1; }
                .lexa-rte .ql-toolbar button:hover .ql-fill,
                .lexa-rte .ql-toolbar button.ql-active .ql-fill { fill: #FF2768; opacity: 1; }
                .lexa-rte .ql-container {
                    border: none;
                    color: #FFFFFF;
                    font-family: inherit;
                    font-size: 14px;
                    line-height: 1.55;
                }
                .lexa-rte .ql-editor {
                    min-height: ${minHeight}px;
                    padding: 14px 16px;
                }
                ${
                  maxHeight
                    ? `
                /* Keep the toolbar fixed: only the text body scrolls. */
                .lexa-rte .ql-toolbar { position: sticky; top: 0; z-index: 2; }
                .lexa-rte .ql-container { max-height: ${maxHeight}px; overflow-y: auto; }
                `
                    : ''
                }
                .lexa-rte .ql-editor.ql-blank::before {
                    color: rgba(255, 255, 255, 0.4);
                    font-style: normal;
                    left: 16px;
                    right: 16px;
                }
                .lexa-rte .ql-picker-options {
                    background: #1a1a1a;
                    border: 1px solid #4F4F4F;
                }
                .lexa-rte .ql-snow .ql-picker.ql-header .ql-picker-label::before,
                .lexa-rte .ql-snow .ql-picker.ql-header .ql-picker-item::before { color: #FFFFFF; }
                /* Color / background pickers: show the swatch grid clearly on the dark toolbar.
                   Width fits 7 swatches per row so the brand palette lines up (pinks row, mustards
                   row, neutrals row). */
                .lexa-rte .ql-snow .ql-color-picker .ql-picker-options,
                .lexa-rte .ql-snow .ql-background .ql-picker-options {
                    background: #141414;
                    border: 1px solid #4F4F4F;
                    border-radius: 8px;
                    padding: 8px;
                    width: 232px;
                    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.65);
                }
                .lexa-rte .ql-snow .ql-color-picker .ql-picker-item,
                .lexa-rte .ql-snow .ql-background .ql-picker-item {
                    border: 1px solid rgba(255, 255, 255, 0.25);
                }
                /* The little color square shown on the toolbar button itself. */
                .lexa-rte .ql-snow .ql-color-picker .ql-picker-label svg .ql-stroke,
                .lexa-rte .ql-snow .ql-background .ql-picker-label svg .ql-stroke { stroke: #FFFFFF; }
                /* "+ Custom colour" row + in-popover picker, injected at the bottom of each color
                   dropdown. clear:both drops the whole block below the floated swatches. */
                .lexa-rte .ql-snow .ql-color-picker .ql-picker-options .rte-custom-wrap,
                .lexa-rte .ql-snow .ql-background .ql-picker-options .rte-custom-wrap {
                    clear: both;
                    width: 100%;
                    margin-top: 6px;
                    border-top: 1px solid #4F4F4F;
                }
                .lexa-rte .rte-custom-color {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    padding: 8px 4px 6px;
                    color: #FFFFFF;
                    font-size: 12px;
                    cursor: pointer;
                }
                .lexa-rte .rte-custom-color:hover { color: #FF2768; }
                .lexa-rte .rte-custom-swatch {
                    width: 16px;
                    height: 16px;
                    border-radius: 3px;
                    border: 1px solid rgba(255, 255, 255, 0.4);
                    background: linear-gradient(135deg, #FF2768 0%, #FFC000 100%);
                }
                .lexa-rte .rte-custom-panel { padding: 2px 2px 4px; }
                .lexa-rte .rte-sv {
                    position: relative;
                    width: 100%;
                    height: 110px;
                    border-radius: 4px;
                    cursor: crosshair;
                }
                .lexa-rte .rte-sv-marker {
                    position: absolute;
                    width: 12px;
                    height: 12px;
                    border-radius: 50%;
                    border: 2px solid #FFFFFF;
                    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6);
                    transform: translate(-50%, -50%);
                    pointer-events: none;
                }
                .lexa-rte .rte-hue {
                    position: relative;
                    width: 100%;
                    height: 12px;
                    margin-top: 10px;
                    border-radius: 6px;
                    cursor: pointer;
                    background: linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%);
                }
                .lexa-rte .rte-hue-marker {
                    position: absolute;
                    top: 50%;
                    width: 14px;
                    height: 14px;
                    border-radius: 50%;
                    border: 2px solid #FFFFFF;
                    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6);
                    transform: translate(-50%, -50%);
                    pointer-events: none;
                }
                .lexa-rte .rte-foot {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    margin-top: 10px;
                }
                .lexa-rte .rte-preview {
                    flex: none;
                    width: 22px;
                    height: 22px;
                    border-radius: 4px;
                    border: 1px solid rgba(255, 255, 255, 0.4);
                }
                .lexa-rte .rte-hex {
                    flex: 1 1 auto;
                    min-width: 0;
                    background: #1E1E1E;
                    border: 1px solid #4F4F4F;
                    border-radius: 4px;
                    color: #FFFFFF;
                    font-size: 11px;
                    padding: 5px 6px;
                }
                /* Scoped with .ql-snow so these win over Quill's '.ql-snow .ql-toolbar button' rule,
                   which otherwise forces our Apply button to width:28px/float:left and clips it. */
                .lexa-rte .ql-snow .rte-apply {
                    flex: none;
                    float: none;
                    width: auto;
                    height: auto;
                    white-space: nowrap;
                    background: hsl(var(--highlight));
                    border: none;
                    border-radius: 6px;
                    color: #FFFFFF !important;
                    font-size: 11px;
                    font-weight: 600;
                    padding: 6px 14px;
                    cursor: pointer;
                }
                .lexa-rte .ql-snow .rte-apply:hover { background: hsl(var(--highlight) / 0.9); }
                /* Embedded images: inline so several sit on one row, spaced apart, draggable to reorder,
                   and never wider than the editor. */
                .lexa-rte .ql-editor img {
                    display: inline-block;
                    vertical-align: top;
                    margin: 4px 8px 4px 0;
                    max-width: 100%;
                    height: auto;
                    cursor: move;
                }
                /* Hover "remove image" (×) button, positioned over the hovered image. */
                .lexa-rte { position: relative; }
                .lexa-rte .rte-img-remove {
                    position: absolute;
                    z-index: 5;
                    width: 22px;
                    height: 22px;
                    align-items: center;
                    justify-content: center;
                    padding: 0;
                    border: none;
                    border-radius: 50%;
                    background: #FF2768;
                    color: #FFFFFF;
                    font-size: 16px;
                    line-height: 1;
                    cursor: pointer;
                    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
                }
                .lexa-rte .rte-img-remove:hover { background: #D11E52; }
                /* Bottom-right drag handle to resize the hovered image. */
                .lexa-rte .rte-img-resize {
                    position: absolute;
                    z-index: 5;
                    width: 14px;
                    height: 14px;
                    border: 2px solid #FF2768;
                    border-radius: 3px;
                    background: #FFFFFF;
                    cursor: nwse-resize;
                    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
                }
            `}</style>
      <ReactQuill
        ref={quillRef}
        theme="snow"
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        modules={modules}
      />
    </div>
  );
};

export default RichTextEditor;

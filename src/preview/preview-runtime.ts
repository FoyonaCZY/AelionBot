import { createContext, useContext, useEffect, useRef } from 'react';
import type {
  EditorCommand,
  EditorResult,
  PreviewAnnotation,
  PreviewEditorState,
  PreviewMode,
  AnnotationTool,
  DomEdit,
} from '../../shared/types/preview-editor-types';
import type { EditableText } from '../../shared/chat/editable-text';
export interface WebPreviewControls {
  state: PreviewEditorState;
  command: (command: EditorCommand) => Promise<EditorResult>;
  save: () => Promise<boolean>;
  discard: () => Promise<void>;
  /** Loads the page again where it stands. */
  reload: () => Promise<void>;
  sendChanges: () => Promise<boolean>;
  busy: boolean;
  canWrite: boolean;
  inspect: () => void;
  primaryLabel: string;
  saveLabel: string;
  /** The page's zoom: page CSS pixels times this are app pixels. */
  zoom: number;
  /** An image of the visible page, pins included. */
  capture: () => Promise<string | undefined>;
}
export interface VideoPreviewControls {
  getCurrentTimeSec: () => number;
  seekTo: (sec: number) => void;
  pause: () => void;
  captureFrame: () => Promise<string | undefined>;
}
/** Something selected in a file, ready to be commented on, sent to the Bot or copied. */
export interface PreviewPick {
  text: string;
  /** Where it is on screen now; undefined once it is gone. */
  rect: () => DOMRect | undefined;
  lines?: { from: number; to: number };
  cells?: string;
  /** Lets go of the selection once it has become a comment. */
  clear?: () => void;
}
/** The match shown, counted from 1, and how many there are. */
export interface PreviewFound {
  active: number;
  total: number;
}
/** Looks for `query` in what is shown: `step` 0 starts, 1 and -1 go to the next and previous match. '' stops. */
export type PreviewFind = (query: string, step: 0 | 1 | -1) => void | Promise<void>;
export interface PreviewRuntime {
  registerFind: (find: PreviewFind) => () => void;
  found: (value: PreviewFound | undefined) => void;
  /** Cells picked in a table; text in a document is read from the browser's own selection. */
  pick: (value: PreviewPick | undefined) => void;
  /** The file on screen was replaced by a newer version, so comments on words have to find their words again. */
  contentChanged: () => void;
  request: (action: () => void) => void;
  initialAnnotations?: PreviewAnnotation[];
  rememberAnnotations: (value: PreviewAnnotation[]) => void;
  mode: PreviewMode;
  tool: AnnotationTool;
  setMode: (mode: PreviewMode) => void;
  setTool: (tool: AnnotationTool) => void;
  web?: WebPreviewControls;
  setWeb: (controls: WebPreviewControls | undefined) => void;
  video?: VideoPreviewControls;
  setVideo: (controls: VideoPreviewControls | undefined) => void;
  openVideoProject?: (project: import('../../shared/types/video-studio-types').VideoProjectDetail) => void;
  selectAnnotation?: (id: string) => void;
  selectedAnnotationId?: string;
  annotations: PreviewAnnotation[];
  setFileAnnotations: (value: PreviewAnnotation[]) => void;
  sendEdits: (edits: DomEdit[]) => Promise<boolean>;
  saved: (value: EditableText) => void;
  /** Phone previews only: which device(s) and colour scheme to show. */
  device?: import('../../shared/preview/preview-devices').PreviewDevicePreset;
}
export const PreviewRuntimeContext = createContext<PreviewRuntime | undefined>(undefined);
export const usePreviewRuntime = () => useContext(PreviewRuntimeContext);
/** Answers Ctrl+F for the viewer that calls it. */
export function usePreviewFind(find: PreviewFind) {
  const register = usePreviewRuntime()?.registerFind,
    latest = useRef(find);
  latest.current = find;
  useEffect(() => register?.((query, step) => latest.current(query, step)), [register]);
}

export type Viewport = { width: number; height: number; fontScale: number };

/** 창 크기·글자 배율에서 파생한 화면 배치. 값은 논리 픽셀 기준이다. */
export type AppLayout = {
  columns: number;
  contentMaxWidth: number;
  editorSideBySide: boolean;
  editorPanelWidth: number;
  compactHeight: boolean;
  tight: boolean;
};

const CONTENT_MAX_WIDTH = 720;
const EDITOR_PHOTO_MIN_WIDTH = 500;
const EDITOR_PANEL_WIDTH = 340;
const MIN_STANDING_BODY_HEIGHT = 460;

export function layoutForViewport(viewport: Viewport): AppLayout {
  const width = viewport.width;
  const height = viewport.height;
  const tight = viewport.fontScale >= 1.6 || width < 360;
  const columns = tight ? 1 : width >= 900 ? 4 : width >= 640 ? 3 : 2;
  const editorPanelWidth = Math.min(width * 0.45, EDITOR_PANEL_WIDTH * Math.min(viewport.fontScale, 1.3));
  return {
    columns,
    contentMaxWidth: Math.min(width, CONTENT_MAX_WIDTH),
    editorSideBySide: width - editorPanelWidth >= EDITOR_PHOTO_MIN_WIDTH || (width >= 600 && height < MIN_STANDING_BODY_HEIGHT),
    editorPanelWidth,
    compactHeight: tight || height < MIN_STANDING_BODY_HEIGHT,
    tight,
  };
}

import { useI18n } from '../i18n';
import { PreviewIcon } from './PreviewIcon';
import { usePreviewWorkbench } from './PreviewWorkbench';

/** In a chat's header while its preview is put away: brings it back with the tabs it had. */
export function PreviewReopen() {
  const { t } = useI18n(),
    workbench = usePreviewWorkbench();
  if (!workbench?.kept) return null;
  return (
    <button
      type="button"
      className="icon-button preview-reopen"
      aria-label={t('打开预览')}
      title={t('打开预览')}
      onClick={workbench.reopen}
    >
      <PreviewIcon name="dock" />
    </button>
  );
}

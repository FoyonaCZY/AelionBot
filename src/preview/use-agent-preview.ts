import { observePreviewModal, previewBlockedByModal } from './preview-modal';
import { useEffect, useRef, useState } from 'react';
import { useFilePreview, type PreviewItem } from './FilePreviewContext';
import { workspacePreviewItem } from './workspace-preview';
import { sourceTextFile } from '../../shared/preview/source-language';
import { previewForConversation, webItemId } from './agent-preview';
import type { AgentPreviewRequest } from '../../shared/preview/agent-preview-types';
import type { AttachmentScope } from '../../shared/types/attachment-types';
export function useAgentPreview(
  requests: AgentPreviewRequest[] | undefined,
  scope: AttachmentScope,
  blocked: boolean,
  onError: (error: unknown) => void,
) {
  const show = useFilePreview(),
    seen = useRef(new Set<string>()),
    [focus, setFocus] = useState(0);
  useEffect(() => {
    const update = () => setFocus((value) => value + 1);
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);
    const stopObserving = observePreviewModal(update);
    return () => {
      stopObserving();
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  useEffect(() => {
    if (blocked || previewBlockedByModal() || !show || !document.hasFocus() || document.visibilityState === 'hidden')
      return;
    const request = previewForConversation(requests || [], scope);
    if (!request || seen.current.has(request.id)) return;
    seen.current.add(request.id);
    if (seen.current.size > 200) seen.current.delete(seen.current.values().next().value!);
    let item: PreviewItem;
    if (request.videoProjectId) {
      const projectId = request.videoProjectId;
      item = {
        id: 'video-project:' + projectId,
        videoProjectId: projectId,
        directoryBotId: request.botId,
        name: request.name,
        size: request.size || 0,
        load: async () => ({
          kind: 'video-project',
          videoProjectId: projectId,
        }),
      };
    } else if (request.target.kind === 'url') {
      const web = {
        kind: 'url' as const,
        url: request.target.url,
        location: request.target.location,
        botId: request.botId,
      };
      item = {
        id: webItemId(request.botId, request.target.url),
        directoryBotId: request.botId,
        name: request.name,
        size: 0,
        load: async () => ({ kind: 'web', web }),
      };
    } else if (request.target.kind === 'workspace')
      item = workspacePreviewItem(request.botId, { name: request.name, path: request.target.path, size: request.size });
    else {
      const file = request.target.file;
      item = {
        id: 'attachment:' + file.id,
        name: file.name,
        size: file.size,
        load: () => window.aelion.previewAttachment(file.id),
        save: () => window.aelion.saveAttachment(file.id),
        ...(sourceTextFile(file.name) ? { editor: { read: () => window.aelion.readEditableAttachment(file.id) } } : {}),
      };
    }
    item.designSessionId = request.designSessionId;
    show([item], 0, { expanded: request.placement === 'full', scope: request.scope, marks: request.marks });
    void window.aelion.acknowledgePreview(request.id).catch(onError);
  }, [requests, scope.kind, scope.id, blocked, show, focus, onError]);
}

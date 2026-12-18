import { useTranslation } from 'react-i18next';
import { usePanel, usePanelState } from './context';

/**
 * A chat role is bound to a model that cannot work (e.g. a realtime model as orchestrator): say so
 * before the user sends anything, with a one-click fix. State comes from `PanelState.modelIssue`.
 */
export function ModelIssueBanner() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const issue = usePanelState((s) => s.modelIssue);
  if (!issue) return null;
  return (
    <div role="alert" data-testid="model-issue" className="od-enter mx-3 mb-1 rounded-xl border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-foreground">
      <p className="break-words">{issue.text}</p>
      <div className="mt-1.5 flex flex-wrap gap-3 text-xs">
        {issue.fixModel && (
          <button type="button" className="font-medium underline" data-testid="model-issue-fix" onClick={() => panel.fixModels()}>
            {t('errors.role.fixButton', { model: issue.fixModel })}
          </button>
        )}
        <button type="button" className="underline" onClick={() => panel.openSettings('models')}>
          {t('errors.role.openModels')}
        </button>
      </div>
    </div>
  );
}

// A data chunk (army data, search index) that failed to load, with a way to
// try again instead of "Loading…" forever, and for an older army data
// version a way back to the Latest (ArmyNotice.jsx).
import {useT} from './i18n.jsx';

/** @param {{what: string, onRetry: () => void, onLatest?: (e: import('react').MouseEvent<HTMLButtonElement>) => void, className?: string}} props */
export default function LoadFailed({what, onRetry, onLatest, className = 'note'}) {
  const t = useT();
  return (
    <div className={className} role="alert">
      {t('load.failed', {what})}{' '}
      <button type="button" className="link-btn" onClick={onRetry}>{t('load.retry')}</button>
      {onLatest && <>{' · '}<button type="button" className="link-btn" onClick={onLatest}>{t('army.useLatest')}</button></>}
    </div>
  );
}
